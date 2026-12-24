import fs from 'fs'
import path from 'path'
import crypto from 'crypto'
import { app, webContents } from 'electron'
import { WebSocketServer, type WebSocket } from 'ws'
import { CdpProtocol, stripDiff, type RelayBackend, type RelayTarget } from './cdpProtocol'
import { emulateInput, emulatesInput } from './cdpInput'
import { compositionDone, hiddenFromClients, holdDebugger } from '@plugins/workbench/api'
import { ENDPOINT_ALREADY_HAS_A_CLIENT } from '@shared/browserTabEnv'
import { loopbackPortOf, machinePageOf, madeInsideAPage, urlOrNull } from '@shared/browserRoute'
import { within } from '@core/within'
import { namesThisMacsServer, reachesThisMacsServer } from '@core/thisMacsServers'

export interface RelayDeps {
  sessionForTab(tabId: string): string | null
  mount(sessionId: string, targetId: string): Promise<number>
  create(sessionId: string, url: string): Promise<RelayTarget>
  close(sessionId: string, targetId: string): Promise<void>
  stage(sessionId: string, targetId: string): Promise<void>
  askForStrip(sessionId: string): void
  setAttached(sessionId: string, targetIds: string[]): void
  cameThroughAForward(guestId: number, url: string): boolean
  addressItWasOpenedFrom(guestId: number): string | undefined
  anotherLiveKoloftOwns(tabId: string): boolean
  everyTabIsBack(): boolean
  pagesThatReachEachOther(guestId: number): number[]
  relayListensOn(port: number | null): void
  addressThatOutlivesKoloft(tabId: string): { port?: number; path: string }
}

// PLATFORM§9
const FORWARD_TIMEOUT_OUTLASTS_CLIENT_TIMEOUTS_MS = 180_000

// PLATFORM§17
const CLIENT_ACTION_TIMEOUT_MS = 5_000
const CLIENT_WAITS_BETWEEN_TRIES_OF_ONE_ACTION_AT_MOST_MS = 500
const QUIET_THAT_ENDS_AN_ACTION_MS = 2 * CLIENT_WAITS_BETWEEN_TRIES_OF_ONE_ACTION_AT_MOST_MS
const AN_ACTION_STARTS_ON_THE_CLIENT_BEFORE_THE_RELAY_SEES_IT_BY_AT_MOST_MS = 500
const INPUT_IS_DROPPED_THIS_LONG_INTO_AN_ACTION_MS =
  CLIENT_ACTION_TIMEOUT_MS - AN_ACTION_STARTS_ON_THE_CLIENT_BEFORE_THE_RELAY_SEES_IT_BY_AT_MOST_MS
const INPUT_DROPPED_FOR_A_WORD =
  'the person at the Mac is typing a word with an input method, so this input was dropped before your action timed out and never reached the page; try the action again'

const SCHEMES_A_MACHINE_MAY_OPEN = new Set(['http:', 'https:', 'about:', 'data:'])
const NO_MAC_FILES_FOR_A_MACHINE =
  'a session on another machine cannot reach files or servers of the Mac Koloft runs on'
const NO_MAC_ADDRESS_FOR_A_MACHINE = `${NO_MAC_FILES_FOR_A_MACHINE}; only localhost, 127.0.0.1 and [::1] mean the machine`

// ADR-0046
function showsTheMachinesOwnLocalhost(url: string, guestId: number | null): boolean {
  return guestId !== null && !!deps?.cameThroughAForward(guestId, url)
}

function showsThisMac(url: string, guestId: number | null): boolean {
  const u = urlOrNull(url)
  if (u?.protocol === 'view-source:' || u?.protocol === 'blob:')
    return showsThisMac(u.pathname, guestId)
  return (
    u?.protocol === 'file:' ||
    machinePageOf(url) !== null ||
    (namesThisMacsServer(url) && !showsTheMachinesOwnLocalhost(url, guestId))
  )
}

// ADR-0046
async function opensThisMac(url: string, pageLoadForwardsLocalhost: boolean): Promise<boolean> {
  const u = urlOrNull(url)
  if (!u || !SCHEMES_A_MACHINE_MAY_OPEN.has(u.protocol)) return true
  if (pageLoadForwardsLocalhost && loopbackPortOf(url) !== null) return false
  return await reachesThisMacsServer(url)
}

async function madeOnThisMac(url: string, guestId: number): Promise<boolean> {
  const maker = new URL(url).pathname
  if (showsThisMac(maker, guestId)) return true
  return !showsTheMachinesOwnLocalhost(maker, guestId) && (await reachesThisMacsServer(maker))
}

async function reachesThisMac(method: string, params: unknown): Promise<boolean> {
  const p = (params ?? {}) as { url?: unknown; data?: { files?: unknown[] } }
  switch (method) {
    case 'Page.navigate':
      return await opensThisMac(String(p.url ?? ''), true)
    case 'Network.loadNetworkResource':
      return await opensThisMac(String(p.url ?? ''), false)
    case 'Fetch.continueRequest':
      return p.url !== undefined && (await opensThisMac(String(p.url), false))
    case 'DOM.setFileInputFiles':
    case 'DOM.getFileInfo':
    case 'Page.setDownloadBehavior':
    case 'Browser.setDownloadBehavior':
      return true
    case 'Input.dispatchDragEvent':
      return (p.data?.files?.length ?? 0) > 0
    default:
      return false
  }
}

interface Client {
  ws: WebSocket
  tabId: string
  onMachine: boolean
  sessionId: string
  protocol: CdpProtocol
  attached: Map<
    string,
    {
      guestId: number
      onMessage: (...a: never[]) => void
      onDetach: () => void
      release: () => void
      frameSessions: Map<string, string>
      inputWorlds: Map<string, number>
    }
  >
}

const BLANK = 'about:blank'
const OPAQUE_ORIGIN = 'null'

let deps: RelayDeps | null = null
let server: WebSocketServer | null = null
let enabled = false
let port = 0
const paths = new Map<string, string>()
// PLATFORM§17
const targetIds = new Map<string, string>()
const tabIds = new Map<string, string>()
const frameIds = new Map<string, string>()

function targetIdFor(tabId: string): string {
  let id = targetIds.get(tabId)
  if (!id) {
    id = crypto.randomBytes(16).toString('hex').toUpperCase()
    targetIds.set(tabId, id)
    tabIds.set(id, tabId)
  }
  return id
}

function tabIdFor(targetId: string): string {
  const tabId = tabIds.get(targetId)
  if (!tabId) throw new Error(`no target ${targetId}`)
  return tabId
}

function asTargets(list: RelayTarget[]): RelayTarget[] {
  return list.map((t) => ({ ...t, targetId: targetIdFor(t.targetId) }))
}

function swapIds<T>(value: T, from: string | undefined, to: string | undefined): T {
  if (!from || !to || from === to || value === undefined || value === null) return value
  const json = JSON.stringify(value)
  if (!json.includes(from)) return value
  return JSON.parse(json.split(from).join(to)) as T
}
const clients = new Map<string, Client>()
const snapshots = new Map<string, RelayTarget[]>()
const machineTabs = new Set<string>()
const NET_ERR_ABORTED = -3
const machineDrivenGuests = new Map<number, { mayShowTheMac: boolean }>()

function pagesReachedFrom(guestId: number): Electron.WebContents[] {
  const reached = deps?.pagesThatReachEachOther(guestId) ?? []
  return reached.flatMap((id) => webContents.fromId(id) ?? [])
}

function contentAddressOf(page: Electron.WebContents): string {
  const url = page.getURL()
  if (url && url !== BLANK && !madeInsideAPage(url)) return url
  if (page.isCrashed()) return ''
  const { origin } = page.mainFrame
  return origin === OPAQUE_ORIGIN ? (deps?.addressItWasOpenedFrom(page.id) ?? '') : `${origin}/`
}

function shownWithinReachOf(guestId: number): { url: string; id: number }[] {
  return pagesReachedFrom(guestId)
    .filter(({ id }) => id === guestId || machineDrivenGuests.get(id)?.mayShowTheMac !== false)
    .map((page) => ({ url: contentAddressOf(page), id: page.id }))
}

function visibleTo(client: Client, list: RelayTarget[]): RelayTarget[] {
  const reachesTheMac = (t: RelayTarget): boolean =>
    showsThisMac(t.url, t.guestId) ||
    (t.guestId !== null &&
      shownWithinReachOf(t.guestId).some(({ url, id }) => showsThisMac(url, id)))
  return asTargets(client.onMachine ? list.filter((t) => !reachesTheMac(t)) : list)
}

export function guestDrivenFromAnotherMachine(guestId: number): boolean {
  return machineDrivenGuests.has(guestId)
}

function fenceForGood(guestId: number): void {
  const page = webContents.fromId(guestId)
  if (!page || machineDrivenGuests.has(guestId)) return
  const fence = { mayShowTheMac: true }
  machineDrivenGuests.set(guestId, fence)
  let startedBehindTheFence = ''
  page.on('did-start-navigation', ({ url, isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) startedBehindTheFence = url
  })
  page.on('did-navigate', () => {
    fence.mayShowTheMac = true
  })
  page.on('did-fail-load', (_e, code, _text, url, isMainFrame) => {
    const thePageStays = !isMainFrame || code === NET_ERR_ABORTED
    if (!thePageStays && url === startedBehindTheFence) fence.mayShowTheMac = false
  })
  page.once('destroyed', () => machineDrivenGuests.delete(guestId))
}

function fenceAllReachedFrom(guestId: number): void {
  for (const page of pagesReachedFrom(guestId)) fenceForGood(page.id)
}

const originsOpenedForAMachine = new Set<string>()

export function notePageOpenedForAMachine(url: string): void {
  const origin = urlOrNull(url)?.origin
  if (origin && origin !== OPAQUE_ORIGIN) originsOpenedForAMachine.add(origin)
}

export function originDrivenFromAnotherMachine(origin: string): boolean {
  return originsOpenedForAMachine.has(origin)
}

export async function openForMachine(
  sessionId: string,
  url: string,
  create: (sessionId: string, url: string) => Promise<RelayTarget>
): Promise<RelayTarget | null> {
  if (await opensThisMac(url, true)) return null
  const t = await create(sessionId, BLANK)
  if (t.guestId === null) throw new Error('could not create a tab')
  fenceForGood(t.guestId)
  if (url !== BLANK)
    void guestOf(t.guestId)
      .loadURL(url)
      .catch(() => {})
  return t
}

export async function machineMayHavePopup(popup: number, url: string): Promise<boolean> {
  fenceForGood(popup)
  return !(await (madeInsideAPage(url) ? madeOnThisMac(url, popup) : opensThisMac(url, true)))
}

export function sessionDrivingAPageReachedFrom(guestId: number): string | null {
  for (const page of pagesReachedFrom(guestId)) {
    const driver = sessionDrivingGuest(page.id)
    if (driver) return driver
  }
  return null
}

export function cdpEnvDir(): string {
  return path.join(app.getPath('userData'), 'cdp')
}

function pathFor(tabId: string): string {
  let p = paths.get(tabId)
  if (!p) {
    p = crypto.randomBytes(16).toString('hex')
    paths.set(tabId, p)
  }
  return p
}

// ADR-0008
export function relayEndpoint(tabId: string): string {
  if (!enabled || !port) return ''
  const lasting = machineTabs.has(tabId) ? undefined : deps?.addressThatOutlivesKoloft(tabId)
  if (lasting) paths.set(tabId, lasting.path)
  return `ws://127.0.0.1:${lasting?.port ?? port}/cdp/${pathFor(tabId)}`
}

export function relayEndpointOnMachine(tabId: string): string {
  machineTabs.add(tabId)
  return relayEndpoint(tabId)
}

export function renewRelayEndpointOnMachine(tabId: string): string {
  relayClientEvicted(tabId, 'the ssh forward to the machine was made again')
  paths.delete(tabId)
  return relayEndpointOnMachine(tabId)
}

const relayEnvOnDisk = new Map<string, string>()
let relayEnvFolderSwept = false

// PLATFORM§69
export function writeRelayEnv(openTabIds: string[]): void {
  const dir = cdpEnvDir()
  try {
    if (!relayEnvFolderSwept) {
      fs.mkdirSync(dir, { recursive: true })
      if (deps?.everyTabIsBack()) {
        for (const name of fs.readdirSync(dir)) {
          // ADR-0004
          const leftBehind = !openTabIds.includes(name) && !deps.anotherLiveKoloftOwns(name)
          if (leftBehind) fs.rmSync(path.join(dir, name), { force: true })
        }
        relayEnvFolderSwept = true
      }
    }
    for (const tabId of [...relayEnvOnDisk.keys()]) {
      if (openTabIds.includes(tabId)) continue
      fs.rmSync(path.join(dir, tabId), { force: true })
      relayEnvOnDisk.delete(tabId)
    }
    for (const tabId of openTabIds) {
      const url = relayEndpoint(tabId)
      if (relayEnvOnDisk.get(tabId) === url) continue
      const file = path.join(dir, tabId)
      if (url) fs.writeFileSync(file, url)
      else fs.rmSync(file, { force: true })
      relayEnvOnDisk.set(tabId, url)
    }
  } catch {
    relayEnvFolderSwept = false
    relayEnvOnDisk.clear()
  }
}

function guestOf(guestId: number): Electron.WebContents {
  const wc = webContents.fromId(guestId)
  if (!wc || wc.isDestroyed()) throw new Error(`guest ${guestId} is gone`)
  return wc
}

function backendFor(client: Client): RelayBackend {
  const d = deps as RelayDeps
  const live = (): void => {
    if (!client.sessionId) throw new Error('the tab has no running session')
  }
  const fence = async (
    reaches: () => boolean | Promise<boolean>,
    refusal = NO_MAC_FILES_FOR_A_MACHINE
  ): Promise<void> => {
    if (client.onMachine && (await reaches())) throw new Error(refusal)
  }
  // PLATFORM§10
  const afterUsersWord = async (): Promise<void> => {
    await compositionDone()
    if (clients.get(client.tabId) !== client) throw new Error('the client disconnected')
  }
  let commandsUnderway = 0
  let lastCommandEndedAt = -Infinity
  let actionStartedAt = 0
  // PLATFORM§17
  const commandArrives = (): void => {
    const now = performance.now()
    if (commandsUnderway === 0 && now - lastCommandEndedAt > QUIET_THAT_ENDS_AN_ACTION_MS)
      actionStartedAt = now
    commandsUnderway++
  }
  const commandEnds = (): void => {
    commandsUnderway--
    lastCommandEndedAt = performance.now()
  }
  const inputOnlyBeforeTheClientGivesUp = async (): Promise<void> => {
    const left = actionStartedAt + INPUT_IS_DROPPED_THIS_LONG_INTO_AN_ACTION_MS - performance.now()
    await within(compositionDone(), Math.max(0, left), INPUT_DROPPED_FOR_A_WORD)
  }
  return {
    targets: () =>
      client.sessionId ? visibleTo(client, snapshots.get(client.sessionId) ?? []) : [],
    mount: async (targetId) => {
      await afterUsersWord()
      live()
      return await d.mount(client.sessionId, tabIdFor(targetId))
    },
    create: async (url) => {
      await afterUsersWord()
      live()
      const t = client.onMachine
        ? await openForMachine(client.sessionId, url, d.create)
        : await d.create(client.sessionId, url)
      if (!t) throw new Error(NO_MAC_ADDRESS_FOR_A_MACHINE)
      return { ...t, targetId: targetIdFor(t.targetId) }
    },
    close: async (targetId) => {
      await afterUsersWord()
      live()
      await d.close(client.sessionId, tabIdFor(targetId))
    },
    version: () => {
      const chrome = process.versions.chrome
      return {
        product: `Chrome/${chrome}`,
        userAgent: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`,
        revision: `@${process.versions.v8}`,
        jsVersion: process.versions.v8
      }
    },
    attachGuest: async (targetId, guestId) => {
      if (client.attached.has(targetId)) return
      const wc = guestOf(guestId)
      if (client.onMachine) fenceForGood(guestId)
      const showsTheMac = async (): Promise<boolean> => {
        const shown = shownWithinReachOf(guestId)
        if (shown.some(({ url, id }) => showsThisMac(url, id))) return true
        const elsewhere = shown.filter(({ url, id }) => !showsTheMachinesOwnLocalhost(url, id))
        const answers = elsewhere.map(({ url }) => reachesThisMacsServer(url))
        return (await Promise.all(answers)).includes(true)
      }
      await fence(showsTheMac)
      if (client.onMachine) fenceAllReachedFrom(guestId)
      let release: () => void
      try {
        release = holdDebugger(wc)
      } catch (e) {
        throw new Error(`cannot attach to ${targetId}: ${String(e)}`)
      }
      try {
        await wc.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
      } catch {}
      const frameSessions = new Map<string, string>()
      const onMessage = (
        _e: unknown,
        method: string,
        params: unknown,
        sessionId?: string
      ): void => {
        if (hiddenFromClients(method, params, sessionId)) return
        const child = noteFrameSession(frameSessions, method, params)
        // PLATFORM§16
        if (child)
          void wc.debugger
            .sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }, child)
            .catch(() => {})
        client.protocol.fromGuest(
          targetId,
          method,
          swapIds(params, frameIds.get(targetId), targetId),
          sessionId
        )
      }
      const onDetach = (): void => {
        client.protocol.forceDetach(targetId, 'Target.detachedFromTarget')
      }
      try {
        const tree = (await wc.debugger.sendCommand('Page.getFrameTree')) as {
          frameTree?: { frame?: { id?: string } }
        }
        const frameId = tree.frameTree?.frame?.id
        if (frameId) frameIds.set(targetId, frameId)
      } catch {}
      const gone = clients.get(client.tabId) !== client
      if (gone || (client.onMachine && (await showsTheMac()))) {
        frameIds.delete(targetId)
        release()
        throw new Error(
          gone
            ? `cannot attach to ${targetId}: the client disconnected`
            : NO_MAC_FILES_FOR_A_MACHINE
        )
      }
      wc.debugger.on('message', onMessage as never)
      wc.debugger.once('detach', onDetach)
      client.attached.set(targetId, {
        guestId,
        onMessage: onMessage as never,
        onDetach: onDetach as never,
        release,
        frameSessions,
        inputWorlds: new Map()
      })
      publishAttached(client)
    },
    detachGuest: (targetId) => {
      const held = client.attached.get(targetId)
      if (!held) return
      client.attached.delete(targetId)
      frameIds.delete(targetId)
      try {
        const wc = guestOf(held.guestId)
        wc.debugger.off('message', held.onMessage as never)
        wc.debugger.off('detach', held.onDetach as never)
        void wc.debugger.sendCommand('Fetch.disable').catch(() => {})
      } catch {}
      held.release()
      publishAttached(client)
    },
    forward: async (targetId, guestId, method, params, sessionId) => {
      commandArrives()
      try {
        return await forwardNow(targetId, guestId, method, params, sessionId)
      } finally {
        commandEnds()
      }
    }
  }
  async function forwardNow(
    targetId: string,
    guestId: number,
    method: string,
    params: unknown,
    sessionId?: string
  ): Promise<unknown> {
    await fence(
      () => reachesThisMac(method, params),
      method === 'Page.navigate' ? NO_MAC_ADDRESS_FOR_A_MACHINE : NO_MAC_FILES_FOR_A_MACHINE
    )
    if (method.startsWith('Input.')) await inputOnlyBeforeTheClientGivesUp()
    await afterUsersWord()
    // PLATFORM§9
    if (method === 'Page.captureScreenshot') {
      await d.stage(client.sessionId, tabIdFor(targetId))
    }
    const wc = guestOf(guestId)
    // PLATFORM§16
    if (method === 'Page.reload' && !sessionId) {
      if ((params as { ignoreCache?: boolean }).ignoreCache) {
        wc.reloadIgnoringCache()
      } else wc.reload()
      return {}
    }
    const frameId = frameIds.get(targetId)
    const send = (m: string, p: object, s: string | undefined): Promise<unknown> =>
      s ? wc.debugger.sendCommand(m, p, s) : wc.debugger.sendCommand(m, p)
    const held = client.attached.get(targetId)
    const emulated = emulatesInput(method)
    const call = emulated
      ? emulateInput(
          {
            send,
            frameSessions: held?.frameSessions ?? new Map(),
            inputWorlds: held?.inputWorlds ?? new Map()
          },
          method,
          params,
          sessionId
        )
      : send(
          method,
          swapIds(leavesServiceWorkersAlone(method, params), targetId, frameId) as object,
          sessionId
        )
    let timer: NodeJS.Timeout | undefined
    try {
      const result = await Promise.race([
        call,
        new Promise<never>((_ok, fail) => {
          timer = setTimeout(
            () =>
              fail(
                new Error(
                  `${method} did not answer within ${FORWARD_TIMEOUT_OUTLASTS_CLIENT_TIMEOUTS_MS}ms`
                )
              ),
            FORWARD_TIMEOUT_OUTLASTS_CLIENT_TIMEOUTS_MS
          )
        })
      ])
      return emulated ? {} : swapIds(result, frameId, targetId)
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}

function noteFrameSession(
  frameSessions: Map<string, string>,
  method: string,
  params: unknown
): string | null {
  const p = (params ?? {}) as {
    sessionId?: string
    targetInfo?: { targetId?: string; type?: string }
  }
  if (!p.sessionId) return null
  if (
    method === 'Target.attachedToTarget' &&
    p.targetInfo?.type === 'iframe' &&
    p.targetInfo.targetId
  ) {
    frameSessions.set(p.targetInfo.targetId, p.sessionId)
    return p.sessionId
  }
  if (method === 'Target.detachedFromTarget') {
    for (const [frame, session] of frameSessions)
      if (session === p.sessionId) frameSessions.delete(frame)
  }
  return null
}

// PLATFORM§16
function leavesServiceWorkersAlone(method: string, params: unknown): unknown {
  const p = params as { autoAttach: boolean; filter?: object[] }
  if (method !== 'Target.setAutoAttach' || !p.autoAttach) return params
  return { ...p, filter: [{ type: 'service_worker', exclude: true }, ...(p.filter ?? [{}])] }
}

function publishAttached(client: Client): void {
  deps?.setAttached(
    client.sessionId,
    [...client.attached.keys()].map((targetId) => tabIds.get(targetId) ?? targetId)
  )
}

function trace(dir: 'in' | 'out', msg: unknown): void {
  const file = process.env.KOLOFT_CDP_LOG
  if (!file) return
  const text = typeof msg === 'string' ? msg : JSON.stringify(msg)
  fs.appendFile(file, `${dir} ${text.slice(0, 2000)}\n`, () => {})
}

function refuse(ws: WebSocket, reason: string): void {
  ws.close(1008, reason)
}

const SESSION_BIND_WAIT_MS = 15_000

async function waitForSession(d: RelayDeps, tabId: string): Promise<string | null> {
  const deadline = Date.now() + SESSION_BIND_WAIT_MS
  for (;;) {
    const sessionId = d.sessionForTab(tabId)
    if (sessionId) return sessionId
    if (Date.now() > deadline) return null
    await new Promise((r) => setTimeout(r, 200))
  }
}

const STRIP_ASKED_AGAIN_EVERY_MS = 1000

async function sessionWhosePagesAreKnown(d: RelayDeps, tabId: string): Promise<string | null> {
  const deadline = Date.now() + SESSION_BIND_WAIT_MS
  let askAt = 0
  for (;;) {
    const sessionId = d.sessionForTab(tabId)
    if (sessionId && snapshots.has(sessionId)) return sessionId
    if (Date.now() > deadline) return null
    if (sessionId && Date.now() >= askAt) {
      d.askForStrip(sessionId)
      askAt = Date.now() + STRIP_ASKED_AGAIN_EVERY_MS
    }
    await new Promise((r) => setTimeout(r, 50))
  }
}

// ADR-0008
function tabForPath(url: string): string | null {
  const m = /^\/cdp\/([a-f0-9]{32})$/.exec(url.split('?')[0] ?? '')
  if (!m) return null
  for (const [tabId, p] of paths) if (p === m[1]) return tabId
  return null
}

async function onConnection(ws: WebSocket, url: string): Promise<void> {
  const d = deps
  const arrivedBeforeClientReady: string[] = []
  let deliver: ((raw: string) => void) | null = null
  // PLATFORM§19
  ws.on('message', (raw) => {
    const text = String(raw)
    trace('in', text)
    if (deliver) deliver(text)
    else arrivedBeforeClientReady.push(text)
  })
  if (!d || !enabled) return refuse(ws, 'the Koloft browser endpoint is off')
  const tabId = tabForPath(url)
  if (!tabId) return refuse(ws, 'unknown endpoint')
  let closed = false
  const drop = (): void => {
    closed = true
    if (clients.get(tabId)?.ws === ws) dropClient(tabId)
  }
  ws.on('close', drop)
  ws.on('error', drop)
  const bound = await waitForSession(d, tabId)
  const sessionId = bound && (await sessionWhosePagesAreKnown(d, tabId))
  if (closed || ws.readyState !== ws.OPEN) return
  if (!enabled) return refuse(ws, 'the Koloft browser endpoint is off')
  if (!bound) return refuse(ws, 'that tab has no session')
  if (!sessionId) return refuse(ws, 'the Koloft window did not say which pages this session has')
  if (clients.has(tabId)) return refuse(ws, ENDPOINT_ALREADY_HAS_A_CLIENT)

  const client: Client = {
    ws,
    tabId,
    onMachine: machineTabs.has(tabId),
    sessionId,
    protocol: undefined as unknown as CdpProtocol,
    attached: new Map()
  }
  client.protocol = new CdpProtocol((msg) => {
    trace('out', msg)
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg))
  }, backendFor(client))
  clients.set(tabId, client)

  let chain = Promise.resolve()
  deliver = (text: string): void => {
    chain = chain.then(() => client.protocol.handle(text)).catch(() => {})
  }
  for (const text of arrivedBeforeClientReady) deliver(text)
  arrivedBeforeClientReady.length = 0
}

function dropClient(tabId: string): void {
  const client = clients.get(tabId)
  if (!client) return
  clients.delete(tabId)
  const backend = backendFor(client)
  for (const targetId of [...client.attached.keys()]) backend.detachGuest(targetId)
  deps?.setAttached(client.sessionId, [])
}

export function startRelay(d: RelayDeps): void {
  deps = d
}

export function setRelayEnabled(on: boolean, openTabIds: string[] = []): void {
  if (on === enabled) {
    writeRelayEnv(openTabIds)
    return
  }
  enabled = on
  if (!on) {
    // PLATFORM§19
    for (const tabId of [...clients.keys()]) {
      const c = clients.get(tabId)
      dropClient(tabId)
      if (c) refuse(c.ws, 'browser control was switched off in Koloft')
    }
    server?.close()
    server = null
    port = 0
    deps?.relayListensOn(null)
    writeRelayEnv(openTabIds)
    return
  }
  port = 0
  // ADR-0008
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  wss.on('connection', (ws, req) => void onConnection(ws, req.url ?? ''))
  wss.on('listening', () => {
    const addr = wss.address()
    if (addr && typeof addr === 'object') {
      port = addr.port
      deps?.relayListensOn(port)
    }
    writeRelayEnv(openTabIds)
  })
  wss.on('error', () => {
    wss.close()
    if (server === wss) server = null
    enabled = false
    port = 0
    deps?.relayListensOn(null)
    for (const tabId of [...clients.keys()]) dropClient(tabId)
    writeRelayEnv(openTabIds)
  })
  server = wss
}

export function relayStripChanged(sessionId: string, next: RelayTarget[]): void {
  const before = snapshots.get(sessionId) ?? []
  snapshots.set(sessionId, next)
  const client = [...clients.values()].find((c) => c.sessionId === sessionId)
  if (!client) return
  const diff = stripDiff(visibleTo(client, before), visibleTo(client, next))
  for (const t of diff.created) void client.protocol.targetCreated(t)
  for (const t of diff.changed) client.protocol.targetInfoChanged(t)
  for (const targetId of diff.destroyed) client.protocol.targetDestroyed(targetId)
}

export function sessionDrivingGuest(guestId: number): string | null {
  for (const client of clients.values()) {
    for (const held of client.attached.values()) {
      if (held.guestId === guestId && client.sessionId) return client.sessionId
    }
  }
  return null
}

export function relayTabRebound(tabId: string, sessionId: string | null): void {
  const client = clients.get(tabId)
  if (!client) return
  if (sessionId !== null && sessionId === client.sessionId) return
  for (const t of visibleTo(client, snapshots.get(client.sessionId) ?? [])) {
    client.protocol.targetDestroyed(t.targetId)
  }
  deps?.setAttached(client.sessionId, [])
  if (!sessionId) {
    client.sessionId = ''
    return
  }
  client.sessionId = sessionId
  for (const t of visibleTo(client, snapshots.get(sessionId) ?? []))
    void client.protocol.targetCreated(t)
}

export function relayClientEvicted(tabId: string, reason: string): void {
  const client = clients.get(tabId)
  if (!client) return
  for (const t of visibleTo(client, snapshots.get(client.sessionId) ?? [])) {
    client.protocol.targetDestroyed(t.targetId)
  }
  dropClient(tabId)
  refuse(client.ws, reason)
}

export function relayAttached(tabId: string): boolean {
  return clients.has(tabId)
}

export function relayTabClosed(tabId: string): void {
  relayClientEvicted(tabId, 'the tab this endpoint belonged to was closed')
  paths.delete(tabId)
  machineTabs.delete(tabId)
  try {
    fs.rmSync(path.join(cdpEnvDir(), tabId), { force: true })
  } catch {}
}
