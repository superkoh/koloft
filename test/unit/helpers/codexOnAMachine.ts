import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { afterEach } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  ENSURE_CODEX_FILE,
  type MachineUpstreamOptions
} from '../../../src/agents/codex/main/codexMachine'

export const KEEPER_REST_MS = 30 * 60_000

export const FAKE_CODEX = path.join(__dirname, '..', '..', 'e2e', 'fixtures', 'fake-codex.js')

export const NOTICED_BY_ITSELF_WITHIN_MS = 10_000

export const LONGER_THAN_ANY_OTHER_ANSWER_MS = 60_000

export type Frame = Record<string, unknown>

export const stops: (() => Promise<void> | void)[] = []

export async function machineServer(): Promise<{
  sock: string
  got: Frame[]
  firstFrame: Promise<Frame>
  send(frame: Frame): void
  close(): void
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-'))
  const sock = path.join(dir, 's.sock')
  const got: Frame[] = []
  let gotTheFirst: (frame: Frame) => void
  const firstFrame = new Promise<Frame>((resolve) => (gotTheFirst = resolve))
  let peer: WebSocket | undefined
  const server = http.createServer()
  const wss = new WebSocketServer({ server })
  wss.on('connection', (ws) => {
    peer = ws
    ws.on('message', (data) => {
      const frame = JSON.parse(String(data)) as Frame
      got.push(frame)
      gotTheFirst(frame)
    })
  })
  await new Promise<void>((resolve) => server.listen(sock, resolve))
  return {
    sock,
    got,
    firstFrame,
    send: (frame) => peer!.send(JSON.stringify(frame)),
    close: () => {
      wss.close()
      server.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
}

export function useCodexMachines(): void {
  afterEach(async () => {
    for (const stop of stops.splice(0)) await stop()
  })
}

export const A_CODEX_WHOSE_TAB_SERVER_STAYS_UP =
  '#!/bin/sh\n[ "$2" = --listen ] || exit 0\nenv > "${3#unix://}.env"\n: > "${3#unix://}"\nexec sleep 30\n'

export interface Machine {
  home: string
  owner: string
  koloft: string
  cwd: string
}

export function aMachine(): Machine {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kcm-own-'))
  stops.push(() => fs.rmSync(home, { recursive: true, force: true }))
  const bin = path.join(home, '.koloft', 'codex-cli', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  fs.writeFileSync(path.join(bin, 'codex'), A_CODEX_WHOSE_TAB_SERVER_STAYS_UP, { mode: 0o755 })
  const machinePackage = path.join(home, '.koloft', 'm-1')
  fs.mkdirSync(machinePackage, { recursive: true })
  fs.writeFileSync(path.join(machinePackage, ENSURE_CODEX_FILE), 'exit 0\n')
  const cwd = path.join(home, 'proj')
  fs.mkdirSync(cwd)
  return {
    home,
    owner: path.join(home, '.codex'),
    koloft: path.join(home, '.koloft', 'codex-home'),
    cwd
  }
}

export const read = (...at: string[]): string => fs.readFileSync(path.join(...at), 'utf8')

export const asTheScreenSentIt: MachineUpstreamOptions['beforeAThreadOpens'] = async (
  _method,
  params
) => params
