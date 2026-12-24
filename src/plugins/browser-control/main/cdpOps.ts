import crypto from 'crypto'
import type { BrowserCdpAttached, BrowserCdpOp, BrowserCdpOpResult } from '@shared/types'
import { CDP_OP_BUDGET_MS } from '@shared/cdpBudget'
import { CHANNELS } from '../shared/ipc'
import {
  guestDrivenFromAnotherMachine,
  machineMayHavePopup,
  openForMachine,
  sessionDrivingAPageReachedFrom,
  sessionDrivingGuest,
  type RelayDeps
} from './cdpRelay'

export interface CdpOpsDeps extends Pick<
  RelayDeps,
  | 'sessionForTab'
  | 'anotherLiveKoloftOwns'
  | 'everyTabIsBack'
  | 'cameThroughAForward'
  | 'addressItWasOpenedFrom'
  | 'pagesThatReachEachOther'
  | 'relayListensOn'
  | 'addressThatOutlivesKoloft'
> {
  push(channel: string, ...args: unknown[]): boolean
}

export class CdpOps {
  private pending = new Map<string, (res: BrowserCdpOpResult) => void>()
  readonly relay: RelayDeps

  constructor(private d: CdpOpsDeps) {
    this.relay = {
      anotherLiveKoloftOwns: d.anotherLiveKoloftOwns,
      everyTabIsBack: d.everyTabIsBack,
      relayListensOn: d.relayListensOn,
      addressThatOutlivesKoloft: d.addressThatOutlivesKoloft,
      sessionForTab: d.sessionForTab,
      mount: async (sessionId, targetId) => {
        const r = await this.op('mount', sessionId, { targetId })
        if (!r.ok || typeof r.guestId !== 'number')
          throw new Error(r.error ?? 'could not open that tab')
        return r.guestId
      },
      create: async (sessionId, url) => {
        const r = await this.op('create', sessionId, { url })
        if (!r.ok || !r.targetId || typeof r.guestId !== 'number') {
          throw new Error(r.error ?? 'could not create a tab')
        }
        return { targetId: r.targetId, url, title: '', guestId: r.guestId }
      },
      close: async (sessionId, targetId) => {
        await this.op('close', sessionId, { targetId })
      },
      stage: async (sessionId, targetId) => {
        await this.op('stage', sessionId, { targetId })
      },
      askForStrip: (sessionId) => void this.op('report', sessionId),
      setAttached: (sessionId, targetIds) => {
        const payload: BrowserCdpAttached = { sessionId, targetIds }
        d.push(CHANNELS.cdpAttached, payload)
      },
      cameThroughAForward: d.cameThroughAForward,
      addressItWasOpenedFrom: d.addressItWasOpenedFrom,
      pagesThatReachEachOther: d.pagesThatReachEachOther
    }
  }

  op(
    kind: BrowserCdpOp['kind'],
    sessionId: string,
    extra: Pick<BrowserCdpOp, 'targetId' | 'url' | 'popup'> = {}
  ): Promise<BrowserCdpOpResult> {
    const opId = crypto.randomUUID()
    return new Promise<BrowserCdpOpResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(opId)
        resolve({ opId, ok: false, error: 'the Koloft window did not answer' })
      }, CDP_OP_BUDGET_MS)
      this.pending.set(opId, (res) => {
        clearTimeout(timer)
        resolve(res)
      })
      const payload: BrowserCdpOp = { opId, kind, sessionId, ...extra }
      if (!this.d.push(CHANNELS.cdpOp, payload))
        this.done({ opId, ok: false, error: 'could not reach the Koloft window' })
    })
  }

  windowGone(): void {
    for (const opId of [...this.pending.keys()])
      this.done({ opId, ok: false, error: 'the Koloft window closed or reloaded' })
  }

  done(res: unknown): void {
    const r = res as BrowserCdpOpResult
    if (!r || typeof r.opId !== 'string') return
    const pending = this.pending.get(r.opId)
    if (!pending) return
    this.pending.delete(r.opId)
    pending(r)
  }

  async openPopupForItsDriver(
    guestId: number,
    url: string,
    popup: number
  ): Promise<'shown' | 'refused' | 'nobody-drives'> {
    const onMachine = guestDrivenFromAnotherMachine(guestId)
    if (onMachine && !(await machineMayHavePopup(popup, url))) return 'refused'
    const driver = onMachine
      ? sessionDrivingAPageReachedFrom(guestId)
      : sessionDrivingGuest(guestId)
    if (!driver) return 'nobody-drives'
    return (await this.op('create', driver, { url, popup })).ok ? 'shown' : 'refused'
  }

  openAsDrivingAgentsTab(guestId: number, url: string): boolean {
    if (guestDrivenFromAnotherMachine(guestId)) {
      const driver = sessionDrivingAPageReachedFrom(guestId)
      if (driver) void openForMachine(driver, url, this.relay.create).catch(() => {})
      return true
    }
    const driver = sessionDrivingGuest(guestId)
    if (driver) void this.op('create', driver, { url })
    return driver !== null
  }
}
