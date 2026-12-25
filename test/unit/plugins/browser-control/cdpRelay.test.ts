import dns from 'dns'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import WebSocket from 'ws'
import type { RelayTarget } from '../../../../src/plugins/browser-control/main/cdpProtocol'
import type { RelayDeps } from '../../../../src/plugins/browser-control/main/cdpRelay'
import { loopbackPortOf, machinePageUrl } from '../../../../src/shared/browserRoute'

let userData = ''
const guests = new Map<number, FakeGuest>()

vi.mock('electron', () => ({
  app: { getPath: (): string => userData },
  webContents: { fromId: (id: number): FakeGuest | undefined => guests.get(id) }
}))

interface FakeGuest {
  id: number
  isDestroyed(): boolean
  getURL(): string
  isCrashed(): boolean
  mainFrame: { origin: string }
  on(event: string, fn: (...a: never[]) => void): void
  pageEvents: EventEmitter
  loadURL: ReturnType<typeof vi.fn>
  once(event: string, fn: () => void): void
  destroy(): void
  debugger: {
    attach: ReturnType<typeof vi.fn>
    detach: ReturnType<typeof vi.fn>
    isAttached(): boolean
    on(event: string, fn: (...a: never[]) => void): void
    once(event: string, fn: (...a: never[]) => void): void
    off(event: string, fn: (...a: never[]) => void): void
    sendCommand: ReturnType<typeof vi.fn>
  }
  reload: ReturnType<typeof vi.fn>
  reloadIgnoringCache: ReturnType<typeof vi.fn>
  listenerCount(): number
  releaseFrameTree(): void
  emit(event: string, ...args: unknown[]): void
}

function fakeGuest(
  id: number,
  opts: { holdFrameTree?: boolean; url?: string; origin?: string; crashed?: boolean } = {}
): FakeGuest {
  const listeners = new Map<string, Set<(...a: never[]) => void>>()
  let attached = false
  let release = (): void => {}
  const add = (event: string, fn: (...a: never[]) => void): void => {
    if (!listeners.has(event)) listeners.set(event, new Set())
    listeners.get(event)?.add(fn)
  }
  const onDestroyed: (() => void)[] = []
  let destroyed = false
  const guest: FakeGuest = {
    id,
    isDestroyed: () => destroyed,
    getURL: () => opts.url ?? 'http://x/a',
    isCrashed: () => !!opts.crashed,
    mainFrame: {
      get origin() {
        if (opts.crashed) throw new Error('its renderer is gone')
        return opts.origin ?? new URL(guest.getURL()).origin
      }
    },
    pageEvents: new EventEmitter(),
    on: (event, fn) => void guest.pageEvents.on(event, fn as (...a: unknown[]) => void),
    loadURL: vi.fn(async () => {}),
    once: (event, fn) => {
      if (event === 'destroyed') onDestroyed.push(fn)
    },
    destroy: () => {
      destroyed = true
      for (const fn of onDestroyed) fn()
    },
    reload: vi.fn(),
    reloadIgnoringCache: vi.fn(),
    debugger: {
      attach: vi.fn(() => {
        attached = true
      }),
      detach: vi.fn(() => {
        attached = false
      }),
      isAttached: () => attached,
      on: add,
      once: add,
      off: (event, fn) => void listeners.get(event)?.delete(fn),
      sendCommand: vi.fn(async (method: string) => {
        if (method === 'Page.getFrameTree') {
          if (opts.holdFrameTree) await new Promise<void>((r) => (release = r))
          return { frameTree: { frame: { id: `frame-${id}` } } }
        }
        return {}
      })
    },
    listenerCount: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
    releaseFrameTree: () => release(),
    emit: (event, ...args) => {
      if (event === 'detach') attached = false
      for (const fn of [...(listeners.get(event) ?? [])]) (fn as (...a: unknown[]) => void)(...args)
    }
  }
  guests.set(id, guest)
  return guest
}

const TAB = 'tab-1'
const SESSION = 'sess-1'
const GUEST_ON_A_FORWARD = 18

interface Harness extends RelayDeps {
  session: string | null
  strip: RelayTarget[]
  popupFamily: number[]
  openedFrom: Record<number, string>
}

function makeDeps(): Harness {
  const h: Harness = {
    session: SESSION,
    strip: [{ targetId: 'bt1', url: 'http://x/a', title: 'A', guestId: 11 }],
    popupFamily: [],
    openedFrom: {},
    addressItWasOpenedFrom: (guestId: number) => h.openedFrom[guestId],
    sessionForTab: () => h.session,
    mount: vi.fn(async (_s: string, tabId: string) => Number(tabId.replace('bt', '1'))),
    create: vi.fn(async (_s: string, url: string) => ({
      targetId: 'bt2',
      url,
      title: '',
      guestId: 12
    })),
    close: vi.fn(async () => {}),
    stage: vi.fn(async () => {}),
    askForStrip: (sessionId: string) => relay.relayStripChanged(sessionId, h.strip),
    setAttached: vi.fn(),
    cameThroughAForward: vi.fn(
      (guestId: number, url: string) =>
        loopbackPortOf(url) !== null && guestId === GUEST_ON_A_FORWARD
    ),
    anotherLiveKoloftOwns: () => false,
    relayListensOn: vi.fn(),
    addressThatOutlivesKoloft: () => undefined,
    pagesThatReachEachOther: (guestId: number) =>
      h.popupFamily.includes(guestId) ? h.popupFamily : [guestId]
  } as unknown as Harness
  return h
}

type Relay = typeof import('../../../../src/plugins/browser-control/main/cdpRelay')

let relay: Relay
let composition: typeof import('../../../../src/plugins/workbench/main/userComposition')
let deps: Harness
const sockets: WebSocket[] = []

interface Conn {
  ws: WebSocket
  closed: Promise<string>
  cmd(method: string, params?: unknown, sessionId?: string): Promise<Record<string, unknown>>
  events: Record<string, unknown>[]
}

let nextId = 1

function connect(): Conn {
  const ws = new WebSocket(relay.relayEndpoint(TAB))
  sockets.push(ws)
  const events: Record<string, unknown>[] = []
  const replies = new Map<number, (m: Record<string, unknown>) => void>()
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw)) as Record<string, unknown>
    if (typeof msg.id === 'number') replies.get(msg.id)?.(msg)
    else events.push(msg)
  })
  const closed = new Promise<string>((resolve) => {
    ws.on('close', (_code, reason) => resolve(String(reason)))
    ws.on('error', () => resolve('error'))
  })
  return {
    ws,
    closed,
    events,
    cmd: (method, params, sessionId) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const id = nextId++
        replies.set(id, resolve)
        closed.then(() => reject(new Error('socket closed before the reply')))
        const send = (): void =>
          ws.send(JSON.stringify({ id, method, params: params ?? {}, sessionId }))
        if (ws.readyState === WebSocket.OPEN) send()
        else ws.on('open', send)
      })
  }
}

async function registered(): Promise<Conn> {
  const c = connect()
  await c.cmd('Browser.getVersion')
  return c
}

async function closedReason(c: Conn): Promise<string> {
  return await Promise.race([
    c.closed,
    new Promise<string>((r) => setTimeout(() => r('<still connected>'), 3_000))
  ])
}

async function until(pred: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`timed out waiting for ${what}`)
}

beforeEach(async () => {
  vi.resetModules()
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'koloft-cdp-relay-'))
  guests.clear()
  fakeGuest(11)
  deps = makeDeps()
  relay = await import('../../../../src/plugins/browser-control/main/cdpRelay')
  composition = await import('../../../../src/plugins/workbench/main/userComposition')
  relay.startRelay(deps)
  relay.relayStripChanged(SESSION, deps.strip)
  relay.setRelayEnabled(true, [TAB])
  await until(() => relay.relayEndpoint(TAB) !== '', 'the relay to listen')
})

afterEach(() => {
  composition.userComposing(false)
  for (const ws of sockets.splice(0)) ws.close()
  relay.setRelayEnabled(false, [])
  fs.rmSync(userData, { recursive: true, force: true })
})

describe('the file each tab reads its relay address from', () => {
  it('a Koloft starting beside one still running leaves that one’s tab files alone, and clears the files of one that has quit', async () => {
    const dir = path.join(userData, 'cdp')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'pty-running-1'), 'ws://running')
    fs.writeFileSync(path.join(dir, 'pty-quit-1'), 'ws://quit')
    vi.resetModules()
    const starting = await import('../../../../src/plugins/browser-control/main/cdpRelay')
    starting.startRelay({ ...deps, anotherLiveKoloftOwns: (tabId) => tabId === 'pty-running-1' })
    starting.writeRelayEnv([])
    expect(fs.readdirSync(dir)).toEqual(['pty-running-1'])
  })

  it('writes the file of a tab whose address changed, and leaves the others as they are', () => {
    const file = path.join(userData, 'cdp', TAB)
    expect(fs.readFileSync(file, 'utf8')).toBe(relay.relayEndpoint(TAB))
    fs.writeFileSync(file, 'untouched')
    relay.writeRelayEnv([TAB])
    expect(fs.readFileSync(file, 'utf8')).toBe('untouched')
  })
})

describe('the address of a tab that may run on without Koloft', () => {
  // ADR-0008 ADR-0062
  it('is the one its terminal host keeps, in place of the relay’s own port, which stands in only until the host has named its own, and the relay answers at its path; a tab on another machine keeps the relay’s own', async () => {
    expect(deps.relayListensOn).toHaveBeenLastCalledWith(expect.any(Number))
    const [relayPort] = vi.mocked(deps.relayListensOn).mock.lastCall!
    const lastingPath = 'ab'.repeat(16)
    deps.addressThatOutlivesKoloft = () => ({ path: lastingPath })
    expect(relay.relayEndpoint(TAB)).toBe(`ws://127.0.0.1:${relayPort}/cdp/${lastingPath}`)
    deps.addressThatOutlivesKoloft = () => ({ port: 4321, path: lastingPath })
    expect(relay.relayEndpoint(TAB)).toBe(`ws://127.0.0.1:4321/cdp/${lastingPath}`)

    const throughTheHost = new WebSocket(`ws://127.0.0.1:${relayPort}/cdp/${lastingPath}`)
    sockets.push(throughTheHost)
    const answered = await new Promise<string>((resolve) => {
      throughTheHost.on('message', (raw) => resolve(String(raw)))
      throughTheHost.on('close', (_code, reason) => resolve(`closed: ${String(reason)}`))
      throughTheHost.on('open', () =>
        throughTheHost.send(JSON.stringify({ id: 1, method: 'Browser.getVersion' }))
      )
    })
    expect(JSON.parse(answered)).toHaveProperty('result')

    expect(relay.relayEndpointOnMachine('pty-far-1')).toContain(`:${relayPort}/`)
    relay.setRelayEnabled(false, [])
    expect(deps.relayListensOn).toHaveBeenLastCalledWith(null)
  })
})

describe('one client per endpoint (D8)', () => {
  it('a refused second connection does not take the first client down with it', async () => {
    const a = await registered()

    const b = connect()
    expect(await closedReason(b)).toBe('this endpoint already has a client')

    const c = connect()
    expect(await closedReason(c)).toBe('this endpoint already has a client')
    expect(deps.setAttached).not.toHaveBeenCalled()
    expect(await a.cmd('Browser.getVersion')).toHaveProperty('result')
  })
})

describe('the master switch reaches connections that are still handshaking (D2)', () => {
  it('refuses a connection that was waiting for its session when the switch went off', async () => {
    deps.session = null
    const a = connect()
    await until(() => deps.sessionForTab(TAB) === null && a.ws.readyState === WebSocket.OPEN, 'a')

    relay.setRelayEnabled(false, [TAB])
    deps.session = SESSION

    expect(await closedReason(a)).toBe('the Koloft browser endpoint is off')
  })
})

describe('a tab whose session went away (§4.4)', () => {
  // PLATFORM§17
  it('BB-38/39: a rebind to the SAME session changes nothing — the client keeps its pages', async () => {
    fakeGuest(11)
    const a = await registered()
    await a.cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false })
    await until(() => a.events.some((e) => e.method === 'Target.attachedToTarget'), 'the attach')
    ;(deps.setAttached as ReturnType<typeof vi.fn>).mockClear()
    const before = a.events.length

    relay.relayTabRebound(TAB, SESSION)
    await new Promise((r) => setTimeout(r, 100))

    const methods = a.events.slice(before).map((e) => e.method)
    expect(methods).not.toContain('Target.detachedFromTarget')
    expect(methods).not.toContain('Target.targetDestroyed')
    expect(deps.setAttached).not.toHaveBeenCalledWith(SESSION, [])
    expect(await a.cmd('Browser.getVersion')).toHaveProperty('result')
  })

  // CODEX§26
  it('a client sent away with the old session frees the endpoint for the next client, which drives the new session', async () => {
    const a = await registered()
    deps.session = 'session-after-clear'

    relay.relayClientEvicted(TAB, 'a new session took over this tab')
    relay.relayTabRebound(TAB, 'session-after-clear')

    expect(await closedReason(a)).toBe('a new session took over this tab')
    const b = await registered()
    await b.cmd('Target.createTarget', { url: 'http://x/new' })
    expect(deps.create).toHaveBeenCalledWith('session-after-clear', 'http://x/new')
  })

  it('answers no targets and refuses to make one while nothing is bound', async () => {
    const a = await registered()
    relay.relayTabRebound(TAB, null)

    const listed = (await a.cmd('Target.getTargets')).result as { targetInfos: unknown[] }
    expect(listed.targetInfos).toEqual([])

    const made = await a.cmd('Target.createTarget', { url: 'http://x/new' })
    expect(String((made.error as { message?: string })?.message)).toContain(
      'the tab has no running session'
    )
    expect(deps.create).not.toHaveBeenCalled()
  })
})

describe("a session on another machine never reaches this Mac's files or servers through the Workbench browser", () => {
  const MAC_FILE = 'file:///Users/me/.ssh/id_ed25519'
  const NAME_FOR_THE_MAC = 'http://mac-server.test/'
  const REFUSED = 'cannot reach files or servers of the Mac'
  const LOOPBACK_MEANS_THE_MACHINE = 'only localhost, 127.0.0.1 and [::1] mean the machine'
  const errorOf = (reply: Record<string, unknown>): string =>
    String((reply.error as { message?: string } | undefined)?.message ?? '')

  beforeEach(() => {
    vi.spyOn(dns.promises, 'lookup').mockImplementation((async (host: string) =>
      host === 'mac-server.test'
        ? [{ address: '127.0.0.1', family: 4 }]
        : [{ address: '93.184.216.34', family: 4 }]) as never)
  })
  afterEach(() => vi.restoreAllMocks())

  async function attachedTo(c: Conn, url: string): Promise<string> {
    const listed = (await c.cmd('Target.getTargets')).result as {
      targetInfos: { targetId: string; url: string }[]
    }
    const targetId = listed.targetInfos.find((t) => t.url === url)?.targetId ?? ''
    return ((await c.cmd('Target.attachToTarget', { targetId })).result as { sessionId: string })
      .sessionId
  }

  const NOTES = 'file:///Users/me/notes.html'
  const REPORT = '0b8a3c52-9d1f-4c55-8a53-3f1f2b7f6f10'
  const NOT_LISTED = 'not listed'

  async function attachingToPopupsLeftOpen(
    popups: { id: number; url: string; origin?: string }[]
  ): Promise<(id: number) => Promise<string>> {
    for (const { id, ...page } of popups) fakeGuest(id, page)
    deps.mount = async (_session, tabId) => Number(tabId.replace('bt', ''))
    relay.relayStripChanged(
      SESSION,
      popups.map(({ id, url }) => ({ targetId: `bt${id}`, url, title: '', guestId: id }))
    )
    const c = await registered()
    const { targetInfos } = (await c.cmd('Target.getTargets')).result as {
      targetInfos: { targetId: string; url: string }[]
    }
    return async (id) => {
      const { url } = popups.find((p) => p.id === id)!
      const targetId = targetInfos.find((t) => t.url === url)?.targetId
      return targetId ? errorOf(await c.cmd('Target.attachToTarget', { targetId })) : NOT_LISTED
    }
  }

  it('refuses to open, navigate to, upload or drag in a Mac file, or open a server on the Mac, however the address is written, or a blob: address whoever made it, and only an address it opens or goes to is answered with the addresses that do mean the machine; web pages still work', async () => {
    relay.relayEndpointOnMachine(TAB)
    const guest = fakeGuest(11)
    const c = await registered()

    for (const url of [
      MAC_FILE,
      'fi\tle:///etc/hosts',
      '\u0001file:///etc/hosts',
      'FILE:/etc/hosts',
      'http://127.0.0.2:8888/tree',
      'http://dev.localhost:3000/',
      NAME_FOR_THE_MAC,
      `blob:file:///${REPORT}`,
      `blob:http://localhost:5173/${REPORT}`,
      `blob:https://example.com/${REPORT}`,
      `blob:null/${REPORT}`
    ]) {
      const refusal = errorOf(await c.cmd('Target.createTarget', { url }))
      expect(refusal, url).toContain(REFUSED)
      expect(refusal, url).toContain(LOOPBACK_MEANS_THE_MACHINE)
    }
    expect(deps.create).not.toHaveBeenCalled()

    const sid = await attachedTo(c, 'http://x/a')
    expect(relay.guestDrivenFromAnotherMachine(11)).toBe(true)
    for (const [method, params] of [
      ['Page.navigate', { url: MAC_FILE }],
      ['Page.navigate', { url: 'fi\nle:///etc/hosts' }],
      ['Page.navigate', { url: `view-source:${MAC_FILE}` }],
      ['Page.navigate', { url: `blob:file:///${REPORT}` }],
      ['Page.navigate', { url: `blob:https://example.com/${REPORT}` }],
      ['Page.navigate', { url: 'http://[::ffff:127.0.0.1]:5173/' }],
      ['Page.navigate', { url: NAME_FOR_THE_MAC }],
      ['Network.loadNetworkResource', { url: MAC_FILE, frameId: 'f', options: {} }],
      ['Fetch.continueRequest', { requestId: 'r', url: MAC_FILE }],
      ['Network.loadNetworkResource', { url: 'http://localhost:3000/', frameId: 'f', options: {} }],
      ['Fetch.continueRequest', { requestId: 'r', url: 'http://127.0.0.1:3000/' }],
      ['DOM.setFileInputFiles', { files: ['/Users/me/.ssh/id_ed25519'], backendNodeId: 1 }],
      ['DOM.getFileInfo', { objectId: 'file-1' }],
      ['Page.setDownloadBehavior', { behavior: 'allow', downloadPath: '/Users/me/Library' }],
      [
        'Input.dispatchDragEvent',
        { type: 'drop', x: 1, y: 1, data: { items: [], files: ['/etc/hosts'] } }
      ]
    ] as const) {
      const refusal = errorOf(await c.cmd(method, params, sid))
      expect(refusal, method).toContain(REFUSED)
      expect(refusal.includes(LOOPBACK_MEANS_THE_MACHINE), method).toBe(method === 'Page.navigate')
    }
    const sent = (): string[] =>
      guest.debugger.sendCommand.mock.calls.map((call) => String(call[0]))
    for (const method of [
      'Page.navigate',
      'Fetch.continueRequest',
      'DOM.setFileInputFiles',
      'DOM.getFileInfo',
      'Page.setDownloadBehavior'
    ])
      expect(sent()).not.toContain(method)

    await c.cmd('Page.navigate', { url: 'https://example.com/' }, sid)
    expect(guest.debugger.sendCommand).toHaveBeenCalledWith('Page.navigate', {
      url: 'https://example.com/'
    })
    c.ws.close()
    await until(() => !relay.relayAttached(TAB), 'the client to go')
    expect(relay.guestDrivenFromAnotherMachine(11)).toBe(true)
    guest.destroy()
    expect(relay.guestDrivenFromAnotherMachine(11)).toBe(false)
  })

  it("opens localhost, 127.0.0.1 and [::1], which in its own tab reach the machine's own servers through a forward on its ssh connection", async () => {
    relay.relayEndpointOnMachine(TAB)
    const made = fakeGuest(12)
    const c = await registered()
    for (const url of ['http://localhost:5173/', 'http://127.0.0.1:3000/', 'http://[::1]:8080/']) {
      expect(errorOf(await c.cmd('Target.createTarget', { url })), url).toBe('')
      expect(made.loadURL).toHaveBeenCalledWith(url)
    }
  })

  it('opens a page it asks for blank first and fences it before loading the address, so even its first load is fenced', async () => {
    relay.relayEndpointOnMachine(TAB)
    const made = fakeGuest(12)
    const c = await registered()
    await c.cmd('Target.createTarget', { url: 'https://example.com/' })
    expect(deps.create).toHaveBeenCalledWith(SESSION, 'about:blank')
    expect(relay.guestDrivenFromAnotherMachine(12)).toBe(true)
    expect(made.loadURL).toHaveBeenCalledWith('https://example.com/')
  })

  it('keeps a page fenced after the client lets go of it, until the page is closed', async () => {
    relay.relayEndpointOnMachine(TAB)
    const guest = fakeGuest(11)
    const c = await registered()
    await attachedTo(c, 'http://x/a')
    await c.cmd('Target.detachFromTarget', { sessionId: 'KOLOFT-1' })
    expect(relay.guestDrivenFromAnotherMachine(11)).toBe(true)
    guest.destroy()
    expect(relay.guestDrivenFromAnotherMachine(11)).toBe(false)
  })

  it('remembers every site a fenced page opened, so its workers stay fenced after the page leaves; an opaque origin is never one of them', () => {
    relay.notePageOpenedForAMachine('https://evil.example/wait')
    relay.notePageOpenedForAMachine('about:blank')
    expect(relay.originDrivenFromAnotherMachine('https://evil.example')).toBe(true)
    expect(relay.originDrivenFromAnotherMachine('https://example.com')).toBe(false)
    expect(relay.originDrivenFromAnotherMachine('null')).toBe(false)
  })

  it('never shows it, or lets it attach to, a tab on a Mac file, a page from an ssh machine or a local server — a localhost page counts as the machine’s only when it came through a forward — even before the strip has caught up', async () => {
    relay.relayEndpointOnMachine(TAB)
    fakeGuest(11)
    fakeGuest(13, { url: NOTES })
    const movesToAFile = { url: 'http://x/before' }
    const moving = fakeGuest(14, movesToAFile)
    relay.relayStripChanged(SESSION, [
      ...deps.strip,
      { targetId: 'bt3', url: NOTES, title: 'notes', guestId: 13 },
      { targetId: 'bt4', url: 'http://x/before', title: 'before', guestId: 14 },
      { targetId: 'bt6', url: 'http://localhost:3000/', title: 'dev server', guestId: 16 },
      {
        targetId: 'bt8',
        url: 'http://localhost:5173/',
        title: 'machine dev server',
        guestId: GUEST_ON_A_FORWARD
      },
      {
        targetId: 'bt7',
        url: machinePageUrl('devbox', '/home/u/report.html'),
        title: 'report',
        guestId: 17
      }
    ])
    const c = await registered()
    await c.cmd('Target.setDiscoverTargets', { discover: true })

    const listed = (await c.cmd('Target.getTargets')).result as {
      targetInfos: { targetId: string; url: string }[]
    }
    expect(listed.targetInfos.map((t) => t.url)).toEqual([
      'http://x/a',
      'http://x/before',
      'http://localhost:5173/'
    ])
    const lagging = listed.targetInfos[1]?.targetId ?? ''
    movesToAFile.url = NOTES
    expect(errorOf(await c.cmd('Target.attachToTarget', { targetId: lagging }))).not.toBe('')
    expect(moving.debugger.attach).not.toHaveBeenCalled()

    relay.relayStripChanged(SESSION, [
      ...deps.strip,
      { targetId: 'bt3', url: NOTES, title: 'notes', guestId: 13 },
      { targetId: 'bt4', url: NOTES, title: 'notes', guestId: 14 },
      { targetId: 'bt5', url: 'file:///Users/me/new.html', title: 'new', guestId: 15 }
    ])
    await c.cmd('Browser.getVersion')
    expect(JSON.stringify(c.events)).not.toContain('file:')
    expect(c.events.map((e) => e.method)).toContain('Target.targetDestroyed')
  })

  it('a report shown at a blob: address counts by the page that made it, also once that page is closed: made by a page of a Mac file or of a server on the Mac it cannot be attached to, nor is it listed when its address says so; made by a web page, or by the machine’s own localhost page, it is listed and can be driven', async () => {
    relay.relayEndpointOnMachine(TAB)
    const [OF_A_FILE, OF_A_LOCAL_SERVER, OF_A_NAMED_SERVER, OF_THE_WEB] = [31, 32, 33, 34]
    const attach = await attachingToPopupsLeftOpen([
      { id: OF_A_FILE, url: `blob:file:///${REPORT}`, origin: 'file://' },
      { id: OF_A_LOCAL_SERVER, url: `blob:http://localhost:3000/${REPORT}` },
      { id: OF_A_NAMED_SERVER, url: `blob:${NAME_FOR_THE_MAC}${REPORT}` },
      { id: OF_THE_WEB, url: `blob:https://example.com/${REPORT}` },
      { id: GUEST_ON_A_FORWARD, url: `blob:http://localhost:5173/${REPORT}` }
    ])

    expect(await attach(OF_A_FILE)).toBe(NOT_LISTED)
    expect(await attach(OF_A_LOCAL_SERVER)).toBe(NOT_LISTED)
    expect(await attach(OF_A_NAMED_SERVER)).toContain(REFUSED)
    expect(await attach(OF_THE_WEB)).toBe('')
    expect(await attach(GUEST_ON_A_FORWARD)).toBe('')
  })

  it('a report, or an empty popup written into, of a sandboxed page, whose own origin says nothing, counts by the address of the page that opened it, also once that page is closed', async () => {
    relay.relayEndpointOnMachine(TAB)
    const [OF_A_FILE, OF_A_LOCAL_SERVER, OF_AN_SSH_MACHINES_PAGE] = [31, 32, 33]
    const [OF_A_NAMED_SERVER, OF_THE_WEB, WRITTEN_BY_A_LOCAL_SERVER] = [34, 35, 36]
    deps.openedFrom = {
      [OF_A_FILE]: NOTES,
      [OF_A_LOCAL_SERVER]: 'http://localhost:3000/',
      [OF_AN_SSH_MACHINES_PAGE]: machinePageUrl('devbox', '/home/u/report.html'),
      [OF_A_NAMED_SERVER]: NAME_FOR_THE_MAC,
      [OF_THE_WEB]: 'https://example.com/',
      [GUEST_ON_A_FORWARD]: 'http://localhost:5173/',
      [WRITTEN_BY_A_LOCAL_SERVER]: 'http://localhost:3000/'
    }
    const attach = await attachingToPopupsLeftOpen(
      Object.keys(deps.openedFrom).map((id) => ({
        id: Number(id),
        url: Number(id) === WRITTEN_BY_A_LOCAL_SERVER ? 'about:blank' : `blob:null/${id}`,
        origin: 'null'
      }))
    )

    for (const hidden of [
      OF_A_FILE,
      OF_A_LOCAL_SERVER,
      OF_AN_SSH_MACHINES_PAGE,
      WRITTEN_BY_A_LOCAL_SERVER
    ])
      expect(await attach(hidden), deps.openedFrom[hidden]).toBe(NOT_LISTED)
    expect(await attach(OF_A_NAMED_SERVER)).toContain(REFUSED)
    expect(await attach(OF_THE_WEB)).toBe('')
    expect(await attach(GUEST_ON_A_FORWARD)).toBe('')
  })

  describe('a page and the popups it opened can read each other, so they count as one', () => {
    const OPENER = 20
    const BLANK_POPUP = 21
    const OTHER_POPUP = 22
    const NEITHER = 23
    const ON_THE_WEB = 'https://example.com/'

    function familyInTheStrip(openerUrl: string): {
      opener: { url: string }
      blankPopup: { url: string; origin: string; crashed?: boolean }
    } {
      const opener = { url: openerUrl }
      const blankPopup: { url: string; origin: string; crashed?: boolean } = {
        url: 'about:blank',
        origin: new URL(openerUrl).origin
      }
      fakeGuest(OPENER, opener)
      fakeGuest(BLANK_POPUP, blankPopup)
      fakeGuest(OTHER_POPUP, { url: 'http://x/other-popup' })
      fakeGuest(NEITHER, { url: 'http://x/neither' })
      deps.popupFamily = [OPENER, BLANK_POPUP, OTHER_POPUP]
      deps.mount = async (_session, tabId) => Number(tabId.replace('bt', ''))
      relay.relayStripChanged(SESSION, [
        { targetId: 'bt20', url: openerUrl, title: 'opener', guestId: OPENER },
        { targetId: 'bt21', url: 'about:blank', title: 'written', guestId: BLANK_POPUP },
        { targetId: 'bt22', url: 'http://x/other-popup', title: 'other', guestId: OTHER_POPUP },
        { targetId: 'bt23', url: 'http://x/neither', title: 'neither', guestId: NEITHER }
      ])
      return { opener, blankPopup }
    }
    const listedUrls = async (c: Conn): Promise<string[]> =>
      (
        (await c.cmd('Target.getTargets')).result as { targetInfos: { url: string }[] }
      ).targetInfos.map((t) => t.url)
    const fenced = (): number[] =>
      [OPENER, BLANK_POPUP, OTHER_POPUP, NEITHER].filter(relay.guestDrivenFromAnotherMachine)

    beforeEach(() => void relay.relayEndpointOnMachine(TAB))

    it('while one of them shows a Mac file, none of them is listed, not the blank popup either', async () => {
      const { opener } = familyInTheStrip(NOTES)
      const c = await registered()
      expect(await listedUrls(c)).toEqual(['http://x/neither'])

      opener.url = ON_THE_WEB
      expect(await listedUrls(c)).toContain('about:blank')
    })

    it('a popup a server on the Mac wrote into stays hidden after the page that wrote it is closed', async () => {
      familyInTheStrip('http://localhost:5173/')
      const c = await registered()
      deps.popupFamily = [BLANK_POPUP]
      expect(await listedUrls(c)).not.toContain('about:blank')
    })

    it('a blank popup whose page crashed does not stop the others from being listed', async () => {
      familyInTheStrip(ON_THE_WEB).blankPopup.crashed = true
      const c = await registered()
      expect(await listedUrls(c)).toEqual(
        expect.arrayContaining([ON_THE_WEB, 'http://x/other-popup', 'http://x/neither'])
      )
    })

    const startsLoading = (guestId: number, url: string): void =>
      void guests
        .get(guestId)
        ?.pageEvents.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false })
    const failsToLoad = (guestId: number, code: number, url: string): void =>
      void guests.get(guestId)?.pageEvents.emit('did-fail-load', {}, code, '', url, true)
    const ABORTED = -3
    const BLOCKED_BY_CLIENT = -20

    it('a popup sent to the Mac once it is fenced, which is refused, is hidden alone and the page that opened it can still be driven, until it goes back to a page of the Mac', async () => {
      const { blankPopup } = familyInTheStrip(ON_THE_WEB)
      const c = await registered()
      await attachedTo(c, ON_THE_WEB)

      startsLoading(BLANK_POPUP, NOTES)
      blankPopup.url = NOTES
      failsToLoad(BLANK_POPUP, ABORTED, NOTES)
      expect(await listedUrls(c)).toEqual(['http://x/neither'])

      failsToLoad(BLANK_POPUP, BLOCKED_BY_CLIENT, NOTES)
      expect(await listedUrls(c)).toEqual([ON_THE_WEB, 'http://x/other-popup', 'http://x/neither'])
      expect(await attachedTo(c, ON_THE_WEB)).toBeTruthy()

      guests.get(BLANK_POPUP)?.pageEvents.emit('did-navigate', {}, NOTES)
      expect(await listedUrls(c)).toEqual(['http://x/neither'])
    })

    it('a page of the Mac that was already on its way when the fence came, and is there only after it, still hides them all', async () => {
      const { opener } = familyInTheStrip(ON_THE_WEB)
      const c = await registered()
      startsLoading(OPENER, NOTES)
      await attachedTo(c, 'about:blank')
      opener.url = NOTES
      guests.get(OPENER)?.pageEvents.emit('did-navigate', {}, NOTES)
      expect(await listedUrls(c)).toEqual(['http://x/neither'])
    })

    it('it cannot attach to a popup it was shown before the page that opened it went to a Mac file or a server on the Mac, and being refused fences no other page of theirs', async () => {
      const { opener } = familyInTheStrip(ON_THE_WEB)
      const c = await registered()
      const { targetInfos } = (await c.cmd('Target.getTargets')).result as {
        targetInfos: { targetId: string; url: string }[]
      }
      const attachTo = (url: string): Promise<Record<string, unknown>> =>
        c.cmd('Target.attachToTarget', {
          targetId: targetInfos.find((t) => t.url === url)!.targetId
        })
      for (const onTheMac of [NOTES, NAME_FOR_THE_MAC]) {
        opener.url = onTheMac
        for (const popup of ['about:blank', 'http://x/other-popup'])
          expect(errorOf(await attachTo(popup)), `${popup} of ${onTheMac}`).not.toBe('')
      }
      for (const popup of [BLANK_POPUP, OTHER_POPUP])
        expect(guests.get(popup)?.debugger.attach).not.toHaveBeenCalled()
      expect(fenced()).not.toContain(OPENER)

      opener.url = ON_THE_WEB
      expect(errorOf(await attachTo('about:blank'))).toBe('')
      expect(fenced()).toEqual([OPENER, BLANK_POPUP, OTHER_POPUP])
    })

    it('once it drives one of them, all of them are fenced, each until it is closed, and a popup any of them opens belongs to its session', async () => {
      familyInTheStrip(ON_THE_WEB)
      const c = await registered()
      expect(fenced()).toEqual([])
      expect(relay.sessionDrivingAPageReachedFrom(OPENER)).toBeNull()

      await attachedTo(c, 'about:blank')
      expect(fenced()).toEqual([OPENER, BLANK_POPUP, OTHER_POPUP])
      expect(relay.sessionDrivingAPageReachedFrom(OPENER)).toBe(SESSION)

      guests.get(BLANK_POPUP)?.destroy()
      expect(fenced()).toEqual([OPENER, OTHER_POPUP])
    })

    it('a new popup is fenced at once, before Koloft has looked up where its address leads, and one that leads to the Mac is refused', async () => {
      familyInTheStrip(ON_THE_WEB)
      const toTheMac = relay.machineMayHavePopup(OTHER_POPUP, NAME_FOR_THE_MAC)
      expect(fenced()).toContain(OTHER_POPUP)
      expect(await toTheMac).toBe(false)
      expect(await relay.machineMayHavePopup(OTHER_POPUP, MAC_FILE)).toBe(false)
      expect(await relay.machineMayHavePopup(OTHER_POPUP, ON_THE_WEB)).toBe(true)
      expect(await relay.machineMayHavePopup(OTHER_POPUP, 'about:blank')).toBe(true)
    })

    it('a report (a blob: address) that a page it drives pops up is judged by its maker: refused when made on a Mac file or a server on the Mac, by loopback address or by name, let through when made by a web page, a page with no address, or the machine’s own localhost page', async () => {
      familyInTheStrip(ON_THE_WEB)
      fakeGuest(GUEST_ON_A_FORWARD)
      const mayShow = (popup: number, maker: string): Promise<boolean> =>
        relay.machineMayHavePopup(popup, `blob:${maker}${REPORT}`)
      for (const onTheMac of ['file:///', 'http://localhost:5173/', NAME_FOR_THE_MAC])
        expect(await mayShow(OTHER_POPUP, onTheMac), onTheMac).toBe(false)
      for (const maker of [ON_THE_WEB, 'null/'])
        expect(await mayShow(OTHER_POPUP, maker), maker).toBe(true)
      expect(await mayShow(GUEST_ON_A_FORWARD, 'http://localhost:5173/')).toBe(true)
    })
  })

  it("a session on this Mac still opens this Mac's files", async () => {
    const guest = fakeGuest(11)
    const c = await registered()
    const sid = await attachedTo(c, 'http://x/a')
    expect(relay.guestDrivenFromAnotherMachine(11)).toBe(false)
    await c.cmd('Page.navigate', { url: MAC_FILE }, sid)
    expect(guest.debugger.sendCommand).toHaveBeenCalledWith('Page.navigate', { url: MAC_FILE })
  })
})

describe("a tab's endpoint made for its machine (each new ssh forward)", () => {
  it('turns the old address away and sends off a client still on it, so an address read off a port another account took after the link dropped opens nothing', async () => {
    const old = relay.relayEndpoint(TAB)
    const onOld = await registered()
    const renewed = relay.renewRelayEndpointOnMachine(TAB)
    expect(renewed).not.toBe(old)
    expect(relay.relayEndpoint(TAB)).toBe(renewed)
    expect(await closedReason(onOld)).toBe('the ssh forward to the machine was made again')

    const stale = new WebSocket(old)
    sockets.push(stale)
    const reason = await new Promise<string>((resolve) =>
      stale.on('close', (_code, r) => resolve(String(r)))
    )
    expect(reason).toBe('unknown endpoint')
    expect(await (await registered()).cmd('Browser.getVersion')).toHaveProperty('result')
  })
})

describe('a client that drops in the middle of an attach', () => {
  it('leaves no debugger attached and no listeners behind', async () => {
    const guest = fakeGuest(11, { holdFrameTree: true })
    const a = await registered()
    const listed = (await a.cmd('Target.getTargets')).result as {
      targetInfos: { targetId: string }[]
    }
    const targetId = listed.targetInfos[0]?.targetId ?? ''

    void a.cmd('Target.attachToTarget', { targetId }).catch(() => {})
    await until(() => guest.debugger.attach.mock.calls.length > 0, 'the debugger to attach')

    a.ws.close()
    await until(
      () => (deps.setAttached as ReturnType<typeof vi.fn>).mock.calls.length > 0,
      'the drop'
    )
    guest.releaseFrameTree()
    await new Promise((r) => setTimeout(r, 100))

    expect(guest.debugger.detach).toHaveBeenCalled()
    expect(guest.listenerCount()).toBe(0)
    for (const call of (deps.setAttached as ReturnType<typeof vi.fn>).mock.calls) {
      expect(call[1]).toEqual([])
    }
  })
})

describe('a guest whose debugger detaches by itself', () => {
  it('delivers each later guest event exactly once after the tab is attached again, because the old message listener is removed', async () => {
    const guest = fakeGuest(11)
    const a = await registered()
    const listed = (await a.cmd('Target.getTargets')).result as {
      targetInfos: { targetId: string }[]
    }
    const targetId = listed.targetInfos[0]?.targetId ?? ''
    await a.cmd('Target.attachToTarget', { targetId })

    guest.emit('detach')
    await until(
      () => a.events.some((e) => e.method === 'Target.detachedFromTarget'),
      'the detach to reach the client'
    )
    await a.cmd('Target.attachToTarget', { targetId })
    guest.emit('message', {}, 'Page.loadEventFired', { timestamp: 1 }, '')
    await until(
      () => a.events.some((e) => e.method === 'Page.loadEventFired'),
      'the guest event to reach the client'
    )
    await new Promise((r) => setTimeout(r, 100))

    expect(a.events.filter((e) => e.method === 'Page.loadEventFired')).toHaveLength(1)
  })
})

describe('a socket that closes while its tab is still binding', () => {
  it('is never registered as the endpoint’s client, so a later client can still connect', async () => {
    let asked = 0
    deps.sessionForTab = (): string | null => {
      asked++
      return deps.session
    }
    deps.session = null
    const a = connect()
    await until(() => asked > 0 && a.ws.readyState === WebSocket.OPEN, 'a to be waiting')

    a.ws.close()
    await a.closed
    await new Promise((r) => setTimeout(r, 100))
    deps.session = SESSION
    asked = 0
    await until(() => asked > 0, 'the wait to see the session')
    await new Promise((r) => setTimeout(r, 100))

    const b = connect()
    expect(await b.cmd('Browser.getVersion')).toHaveProperty('result')
  })
})

describe('a client that connects before the window said which pages its session has, as for a session in the background after a restart', () => {
  it('is not told there are none: the window is asked, again while it does not answer, and the client then gets the pages', async () => {
    deps.session = 'session-in-the-background'
    const asked: string[] = []
    deps.askForStrip = (sessionId) => void asked.push(sessionId)
    const listed: string[][] = []
    const c = connect()
    void c.cmd('Target.getTargets').then((m) => {
      const { targetInfos } = m.result as { targetInfos: { url: string }[] }
      listed.push(targetInfos.map((t) => t.url))
    })
    await until(() => asked.length > 1, 'the window to be asked again')
    expect(new Set(asked)).toEqual(new Set(['session-in-the-background']))
    expect(listed).toEqual([])
    relay.relayStripChanged('session-in-the-background', deps.strip)
    await until(() => listed.length > 0, 'the pages')
    expect(listed).toEqual([['http://x/a']])
  })

  it('is refused, with the reason, once the window has not said for 15 s', async () => {
    deps.session = 'session-in-the-background'
    deps.askForStrip = vi.fn()
    const c = connect()
    await until(() => vi.mocked(deps.askForStrip).mock.calls.length > 0, 'the window to be asked')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 16_000)
    try {
      expect(await closedReason(c)).toBe(
        'the Koloft window did not say which pages this session has'
      )
    } finally {
      clock.mockRestore()
    }
  })
})

// PLATFORM§10
describe('a client driving a page while the user is mid-word in an input method', () => {
  async function attachedGuest(): Promise<{ guest: FakeGuest; a: Conn; sessionId: string }> {
    const guest = fakeGuest(11)
    const a = await registered()
    const listed = (await a.cmd('Target.getTargets')).result as {
      targetInfos: { targetId: string }[]
    }
    const targetId = listed.targetInfos[0]?.targetId ?? ''
    const { sessionId } = (await a.cmd('Target.attachToTarget', { targetId })).result as {
      sessionId: string
    }
    return { guest, a, sessionId }
  }
  const evaluated = (guest: FakeGuest): number =>
    guest.debugger.sendCommand.mock.calls.filter((c) => c[0] === 'Runtime.evaluate').length
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
  }

  it('holds the command until the user finishes the word, then sends it', async () => {
    const { guest, a, sessionId } = await attachedGuest()
    composition.userComposing(true)
    const reply = a.cmd('Runtime.evaluate', { expression: '1' }, sessionId)
    await new Promise((r) => setTimeout(r, 200))
    expect(evaluated(guest)).toBe(0)

    composition.userComposing(false)
    expect(await reply).toHaveProperty('result')
    expect(evaluated(guest)).toBe(1)
  })

  it('drops a held command whose client went away before the word was done, so it never lands on a page a later client drives', async () => {
    const { guest, a, sessionId } = await attachedGuest()
    composition.userComposing(true)
    void a.cmd('Runtime.evaluate', { expression: '1' }, sessionId).catch(() => {})
    await new Promise((r) => setTimeout(r, 100))
    a.ws.close()
    await until(() => !relay.relayAttached(TAB), 'the relay to drop the client')

    composition.userComposing(false)
    await settle()
    expect(evaluated(guest)).toBe(0)
  })

  it('sends the held command anyway once the word has sat untouched for 8 s, so a composition that never ends cannot stall the agent', async () => {
    const { guest, a, sessionId } = await attachedGuest()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      composition.userComposing(true)
      const reply = a.cmd('Runtime.evaluate', { expression: '1' }, sessionId)
      await settle()
      await vi.advanceTimersByTimeAsync(7_000)
      composition.userComposing(true)
      await vi.advanceTimersByTimeAsync(7_000)
      await settle()
      expect(evaluated(guest)).toBe(0)

      await vi.advanceTimersByTimeAsync(1_000)
      await settle()
      expect(evaluated(guest)).toBe(1)
      expect(await reply).toHaveProperty('result')
    } finally {
      vi.useRealTimers()
    }
  })

  describe('an input to the page, which the client gives up on 5 s after its action began', () => {
    const CLICK = { type: 'mousePressed', x: 5, y: 5, button: 'left', clickCount: 1 }
    const clockAndTimersFaked = (): void => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    }
    afterEach(() => vi.useRealTimers())
    const sendLater = (a: Conn, method: string, params: unknown, sessionId: string) => {
      const sent = { reply: undefined as Record<string, unknown> | undefined }
      void a.cmd(method, params, sessionId).then(
        (r) => (sent.reply = r),
        () => {}
      )
      return sent
    }

    // PLATFORM§17
    it('is answered with an error and never sent once it is held 4.5 s into its action, so it cannot land after the client gave up and retried', async () => {
      const { guest, a, sessionId } = await attachedGuest()
      clockAndTimersFaked()
      composition.userComposing(true)
      const click = sendLater(a, 'Input.dispatchMouseEvent', CLICK, sessionId)
      await settle()
      await vi.advanceTimersByTimeAsync(4_500)
      await settle()
      expect(JSON.stringify(click.reply?.error)).toContain('input method')

      composition.userComposing(false)
      await settle()
      expect(evaluated(guest)).toBe(0)
    })

    // PLATFORM§17
    it('counts the time its action already spent held on an earlier command, so a word opened again just before the input drops it at the action’s 4.5 s, not 4.5 s later', async () => {
      const { guest, a, sessionId } = await attachedGuest()
      clockAndTimersFaked()
      composition.userComposing(true)
      const read = sendLater(a, 'Runtime.evaluate', { expression: '1' }, sessionId)
      await settle()
      await vi.advanceTimersByTimeAsync(4_400)
      composition.userComposing(false)
      await settle()
      expect(read.reply).toHaveProperty('result')

      composition.userComposing(true)
      const click = sendLater(a, 'Input.dispatchMouseEvent', CLICK, sessionId)
      await settle()
      await vi.advanceTimersByTimeAsync(200)
      await settle()
      expect(JSON.stringify(click.reply?.error)).toContain('input method')
      expect(evaluated(guest)).toBe(1)
    })

    it('is still sent once the word is picked, when that comes within its action’s 4.5 s', async () => {
      const { guest, a, sessionId } = await attachedGuest()
      clockAndTimersFaked()
      composition.userComposing(true)
      const click = sendLater(a, 'Input.dispatchMouseEvent', CLICK, sessionId)
      await settle()
      await vi.advanceTimersByTimeAsync(3_500)
      await settle()
      expect(evaluated(guest)).toBe(0)

      composition.userComposing(false)
      await settle()
      expect(click.reply).toHaveProperty('result')
      expect(evaluated(guest)).toBe(1)
    })

    // PLATFORM§17
    it('gets a fresh 4.5 s once its client was quiet for 1 s, since that quiet ends the action before it', async () => {
      const { guest, a, sessionId } = await attachedGuest()
      clockAndTimersFaked()
      await a.cmd('Runtime.evaluate', { expression: '1' }, sessionId)
      await vi.advanceTimersByTimeAsync(4_000)
      composition.userComposing(true)
      const click = sendLater(a, 'Input.dispatchMouseEvent', CLICK, sessionId)
      await settle()
      await vi.advanceTimersByTimeAsync(3_000)
      await settle()
      expect(click.reply).toBeUndefined()

      composition.userComposing(false)
      await settle()
      expect(click.reply).toHaveProperty('result')
      expect(evaluated(guest)).toBe(2)
    })

    it('is sent at once, however long its action has run, while no word is open', async () => {
      const { guest, a, sessionId } = await attachedGuest()
      clockAndTimersFaked()
      for (let i = 0; i < 7; i++) {
        await a.cmd('Runtime.evaluate', { expression: '1' }, sessionId)
        await vi.advanceTimersByTimeAsync(900)
      }
      expect(await a.cmd('Input.dispatchMouseEvent', CLICK, sessionId)).toHaveProperty('result')
      expect(evaluated(guest)).toBe(8)
    })
  })
})

// PLATFORM§16
describe('a client that says itself which targets of a page it wants to be attached to', () => {
  interface FilterEntry {
    type?: string
    exclude?: boolean
  }
  const firstMatchDecides = (filter: FilterEntry[], type: string): boolean => {
    const entry = filter.find((e) => e.type === undefined || e.type === type)
    return entry !== undefined && !entry.exclude
  }

  async function attachedToThePage(): Promise<{ guest: FakeGuest; a: Conn; sessionId: string }> {
    const guest = fakeGuest(11)
    const a = await registered()
    const listed = (await a.cmd('Target.getTargets')).result as {
      targetInfos: { targetId: string }[]
    }
    const targetId = listed.targetInfos[0]?.targetId ?? ''
    const { sessionId } = (await a.cmd('Target.attachToTarget', { targetId })).result as {
      sessionId: string
    }
    return { guest, a, sessionId }
  }

  it('can turn that off again, though Chrome refuses to turn it off when any filter comes along', async () => {
    const { guest, a, sessionId } = await attachedToThePage()
    guest.debugger.sendCommand.mockImplementation(
      async (method: string, params?: { autoAttach?: boolean; filter?: FilterEntry[] }) => {
        if (method === 'Target.setAutoAttach' && !params?.autoAttach && params?.filter?.length)
          throw new Error('Target filter should be empty when disabling auto-attach')
        return {}
      }
    )

    const off = { autoAttach: false, waitForDebuggerOnStart: false, flatten: true }
    expect(await a.cmd('Target.setAutoAttach', off, sessionId)).toHaveProperty('result')
  })

  it('is not attached to what it left out, nor to a service worker even when it asked for one, and is attached to the rest', async () => {
    const { guest, a, sessionId } = await attachedToThePage()

    await a.cmd(
      'Target.setAutoAttach',
      {
        autoAttach: true,
        waitForDebuggerOnStart: true,
        flatten: true,
        filter: [{ type: 'worker', exclude: true }, { type: 'service_worker' }, {}]
      },
      sessionId
    )

    const asked = guest.debugger.sendCommand.mock.calls.find((c) => c[0] === 'Target.setAutoAttach')
    const { filter } = asked?.[1] as { filter: FilterEntry[] }
    expect(
      ['worker', 'service_worker', 'iframe'].filter((type) => firstMatchDecides(filter, type))
    ).toEqual(['iframe'])
  })
})

// PLATFORM§16
describe('a client reloading a page', () => {
  it('reloads that guest by itself and never sends Page.reload to its debugger, which reloads the whole Koloft window', async () => {
    const guest = fakeGuest(11)
    const a = await registered()
    const listed = (await a.cmd('Target.getTargets')).result as {
      targetInfos: { targetId: string }[]
    }
    const targetId = listed.targetInfos[0]?.targetId ?? ''
    const attached = (await a.cmd('Target.attachToTarget', { targetId })).result as {
      sessionId: string
    }

    expect(await a.cmd('Page.reload', {}, attached.sessionId)).toHaveProperty('result')
    expect(await a.cmd('Page.reload', { ignoreCache: true }, attached.sessionId)).toHaveProperty(
      'result'
    )

    expect(guest.reload).toHaveBeenCalledTimes(1)
    expect(guest.reloadIgnoringCache).toHaveBeenCalledTimes(1)
    expect(guest.debugger.sendCommand.mock.calls.map((c) => c[0])).not.toContain('Page.reload')
  })
})
