import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import net from 'net'
import path from 'path'
import { createServer, type TLSSocket } from 'tls'
import { isMainThread, parentPort, Worker } from 'worker_threads'
import { BrowserControlDoor } from './browserControlDoor'
import { inFolder } from './inFolder'
import { removeItsFiles } from './itsFiles'
import { Screens } from './screens'
import { drawScreens } from './screenWorker'
import { serveTerminals } from './serveTerminals'
import {
  BOTH_ENDS_PROVE_THE_KEY,
  holderFileOf,
  KOLOFTS_FD,
  readFrames,
  socketOf,
  stoppedAtRestFileOf,
  STOPPED_BY_MACOS,
  THE_HOST_ITSELF,
  told,
  type Settling,
  type ToHost
} from './wire'

const A_KOLOFT_PROVES_ITSELF_WITHIN_MS = 10_000
// PLATFORM§96
const MACOS_STOPS_WHAT_MAY_NOT_RUN_ON_WITHIN_MS = 5_000

function serve(): void {
  process.on('uncaughtException', (error) => console.error(error))

  let settled: Settling | undefined
  let koloftLeftAt = -Infinity
  let keepsTheMacAwake = false
  let awake: ChildProcess | undefined
  let koloft: net.Socket = new net.Socket({ fd: KOLOFTS_FD, readable: true, writable: true })

  const ownFile = (name: string): string => path.join(settled!.folder, name)

  const leaveWord = (name: string): void => {
    try {
      if (settled) fs.writeFileSync(ownFile(name), '')
    } catch (error) {
      console.error(error)
    }
  }

  const noteHolder = (pid: number | undefined): void => {
    if (!settled) return
    try {
      if (pid === undefined) fs.rmSync(ownFile(holderFileOf(process.pid)), { force: true })
      else fs.writeFileSync(ownFile(holderFileOf(process.pid)), String(pid), { mode: 0o600 })
    } catch (error) {
      console.error(error)
    }
  }

  const end = (): void => {
    if (settled) removeItsFiles(settled.folder, process.pid)
    // PLATFORM§27
    process.kill(process.pid, 'SIGKILL')
  }

  const door = new BrowserControlDoor((port) =>
    koloft.write(told(THE_HOST_ITSELF, { browserControlThrough: port }))
  )

  const terminals = serveTerminals(koloft, (hear) => new Screens(new Worker(__filename), hear), {
    told: (message) => {
      if ('settle' in message) {
        settled = message.settle
        noteHolder(settled.koloftPid)
      } else if ('adoptableWith' in message) waitForTheNextKoloft(message.adoptableWith.key)
      else if ('browserControlOn' in message) door.leadsTo(message.browserControlOn)
      else if ('keepsTheMacAwake' in message) keepsTheMacAwake = message.keepsTheMacAwake
    },
    koloftLeft: () => {
      koloftLeftAt = Date.now()
      noteHolder(undefined)
      door.leadsTo(null)
      if (keepsTheMacAwake) {
        awake = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' })
        awake.on('error', (error) => console.error(error))
      }
    },
    stoppedAtRest: (tabId) => leaveWord(stoppedAtRestFileOf(tabId)),
    nothingLeft: end
  })

  const meet = (link: TLSSocket): void => {
    link.on('error', () => {})
    const read = readFrames((_kind, id, body) => {
      const message = JSON.parse(body) as ToHost
      if (id !== THE_HOST_ITSELF || !('takeBackBy' in message)) return
      if (terminals.hasKoloft()) return void link.destroy()
      link.off('data', read)
      koloft = link
      awake?.kill()
      noteHolder(message.takeBackBy.koloftPid)
      terminals.koloftIs(link)
    })
    link.on('data', read)
  }

  // ADR-0062
  const waitForTheNextKoloft = (key: string): void => {
    if (!settled) return
    const { folder, stopsWhatRestsForMs } = settled
    const proveWithin = {
      handshakeTimeout: A_KOLOFT_PROVES_ITSELF_WITHIN_MS,
      pskCallback: () => Buffer.from(key, 'hex')
    }
    const server = createServer({ ...BOTH_ENDS_PROVE_THE_KEY, ...proveWithin }, meet)
    server.on('error', (error) => console.error(error))
    server.on('tlsClientError', (_error, link) => link.destroy())
    server.on('listening', () => terminals.keepsTerminalsWithoutKoloft(stopsWhatRestsForMs))
    fs.rmSync(ownFile(socketOf(process.pid)), { force: true, recursive: true })
    inFolder(folder, () => server.listen(socketOf(process.pid)))
  }

  process.on('SIGTERM', () => {
    const justLeftAlone =
      !terminals.hasKoloft() &&
      Date.now() - koloftLeftAt < MACOS_STOPS_WHAT_MAY_NOT_RUN_ON_WITHIN_MS
    terminals.hangUpAllAndEnd()
    if (justLeftAlone) leaveWord(STOPPED_BY_MACOS)
  })
}

if (isMainThread) serve()
else drawScreens(parentPort!)
