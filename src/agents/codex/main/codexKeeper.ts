import { THREAD_STATUSES_AT_REST } from './codexListening'

export const KEEPER_FILE = 'codex-keeper.js'

const LOOK_MS = 10_000
const ANSWERS_WITHIN_MS = 2000
const RECONNECT_MS = 5000
const STOP_GRACE_MS = 1200
const SUBSCRIBES_EVERY_MS = 2000
const SUBSCRIBING = 'k-s-sub-'
const EVERY_COMMAND_LINE_OF_A_BUSY_MACHINE_BYTES = 64 * 1024 * 1024

// ADR-0039 CODEX§47 PLATFORM§102
export const KEEPER_JS = `const net = require('net')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { execFileSync } = require('child_process')
process.on('SIGHUP', () => {})
const [S, restArg] = process.argv.slice(2)
const REST_MS = Number(restArg)
const SOCK = S + '.sock'
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}
const server = Number(fs.readFileSync(S + '.pid', 'utf8'))
fs.writeFileSync(S + '.keeper', String(process.pid))
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const said = new Map()
const subscribed = new Set()
let socket
let restSince
let round = 0
let stopping = false

function send(frame) {
  if (!socket) return
  const payload = Buffer.from(JSON.stringify(frame))
  const mask = crypto.randomBytes(4)
  let head
  if (payload.length < 126) head = Buffer.from([0x81, 0x80 | payload.length])
  else if (payload.length < 65536) head = Buffer.from([0x81, 0xfe, payload.length >> 8, payload.length & 255])
  else {
    head = Buffer.alloc(10)
    head[0] = 0x81
    head[1] = 0xff
    head.writeBigUInt64BE(BigInt(payload.length), 2)
  }
  for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
  socket.write(Buffer.concat([head, mask, payload]))
}

function heard(text) {
  try {
    const frame = JSON.parse(text)
    if (frame.id === 'k-s-loaded') {
      for (const thread of Array.isArray(frame.result?.data) ? frame.result.data : [])
        if (!subscribed.has(thread)) send({ id: '${SUBSCRIBING}' + thread, method: 'thread/resume', params: { threadId: thread, excludeTurns: true } })
    } else if (typeof frame.id === 'string' && frame.id.startsWith('${SUBSCRIBING}')) {
      if (!(frame.error && frame.error.code === -32600)) subscribed.add(frame.id.slice(${SUBSCRIBING.length}))
    } else if (typeof frame.id === 'string' && frame.id.startsWith('k-')) said.set(frame.id, frame)
  } catch {}
}

function connect() {
  const c = net.connect(SOCK)
  let buffer = Buffer.alloc(0)
  let upgraded = false
  c.on('connect', () => {
    c.write('GET / HTTP/1.1\\r\\nHost: localhost\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Version: 13\\r\\nSec-WebSocket-Key: ' + crypto.randomBytes(16).toString('base64') + '\\r\\n\\r\\n')
  })
  c.on('data', (data) => {
    buffer = Buffer.concat([buffer, data])
    if (!upgraded) {
      const end = buffer.indexOf('\\r\\n\\r\\n')
      if (end < 0) return
      if (!buffer.toString('latin1', 0, 12).startsWith('HTTP/1.1 101')) return c.destroy()
      buffer = buffer.subarray(end + 4)
      upgraded = true
      socket = c
      send({ id: 'k-init', method: 'initialize', params: { clientInfo: { name: 'koloft-keeper', title: 'Koloft', version: '1' }, capabilities: { experimentalApi: true } } })
      send({ method: 'initialized' })
    }
    while (buffer.length >= 2) {
      const op = buffer[0] & 15
      let length = buffer[1] & 127
      let at = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        at = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        at = 10
      }
      if (buffer.length < at + length) return
      const payload = buffer.subarray(at, at + length)
      buffer = buffer.subarray(at + length)
      if (op === 1) heard(payload.toString())
      else if (op === 8) c.destroy()
    }
  })
  c.on('error', () => {})
  c.on('close', () => {
    if (socket === c) socket = undefined
    subscribed.clear()
    if (alive(server)) setTimeout(connect, ${RECONNECT_MS})
    else if (!stopping) process.exit(0)
  })
}

function koloftIsHere() {
  try {
    return execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8', maxBuffer: ${EVERY_COMMAND_LINE_OF_A_BUSY_MACHINE_BYTES} })
      .split('\\n')
      .some((line) => line.includes('app-server proxy') && line.includes(SOCK))
  } catch {
    return true
  }
}

function treeOf(root) {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' })
    .trim()
    .split('\\n')
    .map((line) => line.trim().split(/\\s+/).map(Number))
  const tree = new Set([root])
  let grew = true
  while (grew) {
    grew = false
    for (const [pid, ppid] of rows)
      if (tree.has(ppid) && !tree.has(pid)) {
        tree.add(pid)
        grew = true
      }
  }
  return [...tree]
}

async function stopTheServer() {
  stopping = true
  const tree = treeOf(server)
  for (const pid of tree) try { process.kill(pid, 'SIGTERM') } catch {}
  await wait(${STOP_GRACE_MS})
  for (const pid of tree) try { process.kill(pid, 'SIGKILL') } catch {}
  const dir = path.dirname(S)
  for (const name of fs.readdirSync(dir))
    if (name.startsWith(path.basename(S) + '.')) fs.rmSync(path.join(dir, name), { force: true })
  process.exit(0)
}

async function look() {
  const r = ++round
  send({ id: 'k-' + r + '-loaded', method: 'thread/loaded/list', params: {} })
  await wait(${ANSWERS_WITHIN_MS})
  const loaded = said.get('k-' + r + '-loaded')?.result?.data
  said.delete('k-' + r + '-loaded')
  if (!Array.isArray(loaded)) return false
  fs.writeFileSync(S + '.thread', loaded.join('\\n') + '\\n')
  for (const thread of loaded) {
    send({ id: 'k-' + r + '-read-' + thread, method: 'thread/read', params: { threadId: thread } })
    send({ id: 'k-' + r + '-bg-' + thread, method: 'thread/backgroundTerminals/list', params: { threadId: thread } })
  }
  await wait(${ANSWERS_WITHIN_MS})
  let rests = true
  for (const thread of loaded) {
    const status = said.get('k-' + r + '-read-' + thread)?.result?.thread?.status?.type
    const bg = said.get('k-' + r + '-bg-' + thread)?.result?.data
    if (!${JSON.stringify(THREAD_STATUSES_AT_REST)}.includes(status) || !Array.isArray(bg) || bg.length) rests = false
    for (const end of ['read', 'bg']) said.delete('k-' + r + '-' + end + '-' + thread)
  }
  return rests
}

async function main() {
  connect()
  setInterval(() => {
    if (!koloftIsHere()) return send({ id: 'k-s-loaded', method: 'thread/loaded/list', params: {} })
    if (subscribed.size) socket?.destroy()
  }, ${SUBSCRIBES_EVERY_MS})
  for (;;) {
    await wait(${LOOK_MS})
    if (!alive(server)) process.exit(0)
    const rests = (await look()) && !koloftIsHere()
    if (!rests) restSince = undefined
    else {
      restSince ??= Date.now()
      if (Date.now() - restSince >= REST_MS) await stopTheServer()
    }
  }
}
main()
`
